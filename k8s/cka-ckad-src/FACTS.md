# Verified facts (web research, kubernetes.io / helm.sh / gateway-api / linuxfoundation, read 2026-12-26)

Use these where version or status matters. For plain YAML shapes, use well-known stable API shapes.
"[S]" items came through a summariser: state them, but avoid presenting long text as a verbatim quote.

## Versions and exams
- Newest Kubernetes: v1.38.0 (16 Dec 2026). Supported: 1.38, 1.37 (1.37.4), 1.36 (1.36.8). ~1 year of patches each. Docs site = v1.38.
- CKA and CKAD exams currently run Kubernetes v1.37 (environment follows a release by about 4 to 8 weeks).
- Both exams: 2 hours, 15-20 performance tasks, pass mark 66%, $445, valid 2 years, one free retake, 12 months to schedule,
  two killer.sh simulator sessions (36 h each), PSI Bridge proctoring (PSI Secure Browser), results within 24 h.
- CKA domains: Troubleshooting 30%; Cluster Architecture, Installation & Configuration 25%; Services & Networking 20%;
  Workloads & Scheduling 15%; Storage 10%.
- CKAD domains: Application Design and Build 20%; Application Deployment 20%; Application Observability and Maintenance 15%;
  Application Environment, Configuration and Security 25%; Services and Networking 20%.
- Allowed docs in the exam: kubernetes.io/docs, kubernetes.io/blog, helm.sh/docs; CKA also gateway-api.sigs.k8s.io.
- Exam environment: each task names a host: `ssh <nodename>`, then `exit` back to `base`. No nested ssh. `sudo -i` for root.
  Pre-installed on hosts: kubectl with alias `k` and bash completion, yq, curl, wget, man. (tmux/jq/vim not confirmed by the docs page.)
  Terminal copy/paste: Ctrl+Shift+C / Ctrl+Shift+V. Ctrl+W closes the tab: use Ctrl+Alt+W.
- Version skew: kubelet may be up to 3 minors older than kube-apiserver, never newer. kube-proxy same. controller-manager / scheduler
  up to 1 older. kubectl within +-1 minor. HA apiservers within 1 minor. Never skip a minor when upgrading.
  Order: apiserver, then controller-manager/scheduler, then kubelet + kube-proxy. Drain a node before a minor kubelet upgrade.

## Workloads
- Deployment defaults: strategy RollingUpdate, maxSurge 25%, maxUnavailable 25%, revisionHistoryLimit 10, progressDeadlineSeconds 600, replicas 1.
  `--record` is deprecated: set the annotation `kubernetes.io/change-cause` (kubectl annotate).
- In-place Pod resize: GA (stable, v1.35). `kubectl patch pod NAME --subresource resize --patch '{...}'` (kubectl >= 1.32).
  `resizePolicy: [{resourceName: cpu, restartPolicy: NotRequired}, {resourceName: memory, restartPolicy: RestartContainer}]`.
  Only cpu and memory. Conditions: PodResizePending (reason Infeasible or Deferred), PodResizeInProgress. QoS class cannot change.
  Not for Windows, not for static CPU/memory manager policy.
- Pod-level resources (`spec.resources` on the Pod): stable in v1.38.
- Native sidecar containers: stable since v1.33. An init container with `restartPolicy: Always`. Starts before app containers,
  runs for the Pod's life, supports probes, stops after the app containers (reverse order).
- Init containers: run one by one, each must exit 0. No probes. Effective request = max(largest init request, sum of app requests).
- HPA: desired = ceil(current * currentMetric / targetMetric). Tolerance 10% (per-HPA `behavior.scaleUp.tolerance`, stable v1.37).
  Sync period 15 s. Scale-down stabilization window 300 s. Scale-up default policies: 100% or 4 pods per 15 s, whichever is larger.
  Needs resource requests and metrics-server (metrics.k8s.io). API autoscaling/v2. `kubectl autoscale deployment NAME --min=2 --max=5 --cpu=80%`
  (older kubectl: `--cpu-percent=80`). Scale to zero: beta in v1.37.
- VPA: NOT part of core Kubernetes. Install: `git clone https://github.com/kubernetes/autoscaler.git; cd autoscaler/vertical-pod-autoscaler; ./hack/vpa-up.sh`.
  Three pods in kube-system: recommender, updater, admission-controller. Current VPA 1.8.x (K8s 1.36-1.38). API autoscaling.k8s.io/v1.
  updateMode: Off, Initial, Recreate (default), InPlaceOrRecreate, InPlace (alpha), Auto (deprecated, same as Recreate).
  resourcePolicy.containerPolicies: containerName, minAllowed, maxAllowed, controlledResources, controlledValues (RequestsAndLimits | RequestsOnly).
  Read with `kubectl describe vpa NAME` (status.recommendation.containerRecommendations: target, lowerBound, upperBound, uncappedTarget).
- Probes: defaults initialDelaySeconds 0, periodSeconds 10, timeoutSeconds 1, successThreshold 1, failureThreshold 3.
  Handlers exec (exit 0), httpGet (200-399), tcpSocket (port open), grpc (SERVING). Startup probe holds back the other two.
- Job: backoffLimit default 6, parallelism default 1, restartPolicy Never or OnFailure only, ttlSecondsAfterFinished, activeDeadlineSeconds,
  completionMode Indexed, suspend. CronJob: timeZone (stable 1.27), concurrencyPolicy Allow|Forbid|Replace,
  successfulJobsHistoryLimit 3, failedJobsHistoryLimit 1, startingDeadlineSeconds, suspend.
- Resources: over memory limit = OOM kill (exit 137); over CPU limit = throttled. `400m` memory means 0.4 byte: use Mi.
- QoS: Guaranteed (every container requests = limits for cpu and memory), Burstable, BestEffort. Eviction: BestEffort first.

## Scheduling and admission
- Taint effects NoSchedule, PreferNoSchedule, NoExecute. `kubectl taint nodes node1 key=value:NoSchedule` and `...:NoSchedule-` to remove.
  Operators Equal (default), Exists. (Gt/Lt alpha.) Default tolerations for not-ready/unreachable: 300 s.
  Control plane taint: `node-role.kubernetes.io/control-plane:NoSchedule`.
- Node affinity operators In, NotIn, Exists, DoesNotExist, Gt, Lt. nodeSelectorTerms are ORed, matchExpressions in one term are ANDed. weight 1-100.
- PriorityClass (scheduling.k8s.io/v1): value up to 1,000,000,000; system-cluster-critical 2000000000, system-node-critical 2000001000;
  preemptionPolicy PreemptLowerPriority (default) | Never; globalDefault.
- Scheduler config: `apiVersion: kubescheduler.config.k8s.io/v1`, `kind: KubeSchedulerConfiguration`, `profiles[].schedulerName`, plugins per extension point.
  Default plugins include PrioritySort, NodeResourcesFit, NodeName, NodeUnschedulable, TaintToleration, NodeAffinity, NodePorts,
  PodTopologySpread, InterPodAffinity, ImageLocality, NodeResourcesBalancedAllocation, VolumeBinding, DefaultPreemption, DefaultBinder.
- DaemonSet pods are placed by the default scheduler (controller adds node affinity) and get tolerations for not-ready, unreachable,
  disk/memory/pid-pressure, unschedulable automatically.
- Admission plugins on by default in 1.38: CertificateApproval, CertificateSigning, CertificateSubjectRestriction, DefaultIngressClass,
  DefaultStorageClass, DefaultTolerationSeconds, LimitRanger, MutatingAdmissionPolicy, MutatingAdmissionWebhook, NamespaceLifecycle,
  PersistentVolumeClaimResize, PodSecurity, Priority, ResourceQuota, RuntimeClass, ServiceAccount, StorageObjectInUseProtection,
  TaintNodesByCondition, ValidatingAdmissionPolicy, ValidatingAdmissionWebhook. (NodeRestriction is added by kubeadm.)
  NamespaceAutoProvision is not on by default. Flags `--enable-admission-plugins`, `--disable-admission-plugins`.
  Mutating phase first, then validating. Webhook timeout default 10 s, failurePolicy default Fail.
- ValidatingAdmissionPolicy: stable since v1.30 (CEL, admissionregistration.k8s.io/v1). MutatingAdmissionPolicy: stable since v1.36.

## Security
- Auth methods: X.509 client certs (`--client-ca-file`), static token file (`--token-auth-file`, csv token,user,uid,"groups"),
  bootstrap tokens, service account tokens, OIDC / structured authentication config (stable 1.34), webhook, authenticating proxy.
  Basic auth (`--basic-auth-file`) was removed in v1.19.
- Authorization modes: Node, RBAC, ABAC, Webhook, AlwaysAllow, AlwaysDeny. Checked in order; first allow or deny wins; no opinion from all = deny.
  kubeadm default `--authorization-mode=Node,RBAC`.
- ServiceAccount tokens: since v1.22 pods get a short-lived projected token (TokenRequest API); since v1.24 no token Secret is auto-created.
  `kubectl create token NAME [--duration 1h]`. Long-lived: Secret of type kubernetes.io/service-account-token with annotation
  `kubernetes.io/service-account.name`. `automountServiceAccountToken: false` (Pod spec wins over the ServiceAccount).
- CSR API: certificates.k8s.io/v1, `signerName: kubernetes.io/kube-apiserver-client`, `expirationSeconds` (min 600), usages ["client auth"].
  `kubectl certificate approve|deny NAME`. kubeadm: `kubeadm certs check-expiration`, `kubeadm certs renew all`; leaf certs 1 year, CA 10 years.
- Encryption at rest: `apiserver.config.k8s.io/v1` `EncryptionConfiguration`, flag `--encryption-provider-config`. Providers identity, aescbc,
  aesgcm, secretbox, kms v2 (stable 1.29; kms v1 deprecated). Key: `head -c 32 /dev/urandom | base64`.
  Re-encrypt: `kubectl get secrets --all-namespaces -o json | kubectl replace -f -`. Stored value starts with `k8s:enc:aescbc:v1:key1`.
- imagePullPolicy default: Always for `:latest` or no tag, IfNotPresent otherwise.
- API removals: 1.25 (batch/v1beta1 CronJob, policy/v1beta1 PDB and PodSecurityPolicy, discovery v1beta1), 1.26 (autoscaling/v2beta2),
  1.29 and 1.32 (flowcontrol betas). Policy: GA never removed within a major version; beta served 9 months / 3 releases after deprecation; alpha any time.
  `kubectl convert -f old.yaml --output-version apps/v1` (separate plugin). `--runtime-config=group/version=true|false` on kube-apiserver.

## Networking
- kube-proxy modes on Linux: iptables (default in 1.38), nftables (kernel 5.13+, planned future default), ipvs (deprecated since v1.35,
  off by default from v1.40, removal planned v1.43). kube-proxy is listed as optional (some CNIs replace it).
- NodePort range 30000-32767. EndpointSlices are the API; Endpoints is deprecated since v1.33.
- DNS: `svc.ns.svc.cluster.local`; pod `10-244-1-5.ns.pod.cluster.local`; StatefulSet pod `web-0.nginx.ns.svc.cluster.local`.
  resolv.conf: `search ns.svc.cluster.local svc.cluster.local cluster.local`, `options ndots:5`. dnsPolicy default ClusterFirst.
  CoreDNS: Deployment `coredns`, ConfigMap `coredns` (key Corefile), Service `kube-dns` in kube-system, ports 53 UDP/TCP.
- Ingress API (networking.k8s.io/v1) is stable but frozen; the project recommends Gateway API for new work.
  pathType Exact | Prefix | ImplementationSpecific. Default class annotation `ingressclass.kubernetes.io/is-default-class: "true"`.
- ingress-nginx (the community controller) was RETIRED in March 2026: no more releases or security fixes; repos read-only.
  Existing installs keep running. Alternatives: Gateway API implementations, or another Ingress controller. Migration tool: ingress2gateway 1.0.
  (F5's separate NGINX Ingress Controller is a different project.)
- Gateway API: install pin on the docs is v1.7.1:
  `kubectl apply --server-side -f https://github.com/kubernetes-sigs/gateway-api/releases/download/v1.7.1/standard-install.yaml`.
  Standard channel: GatewayClass, Gateway, HTTPRoute, GRPCRoute, ReferenceGrant, BackendTLSPolicy (v1.4), TLSRoute (v1.5), TCPRoute/UDPRoute (v1.6).
  API group gateway.networking.k8s.io/v1. Roles: infrastructure provider (GatewayClass), cluster operator (Gateway), app developer (HTTPRoute).
  Filters RequestRedirect, URLRewrite, RequestHeaderModifier; backendRefs weights; listener tls mode Terminate + certificateRefs; allowedRoutes.
- NetworkPolicy: pods non-isolated by default; policies additive; needs a CNI that enforces them; `endPort` stable.
  One `from` item with namespaceSelector AND podSelector = both must match; two items = either.
- CNI: config in /etc/cni/net.d, binaries in /opt/cni/bin; the container runtime loads CNI plugins (kubelet flags removed in 1.24).
  Weave Net repository was archived in June 2024 (dead project): teach it as history; use Calico, Cilium or Flannel.
- Ports: 6443 apiserver; 2379-2380 etcd; 10250 kubelet; 10259 scheduler; 10257 controller-manager; 10256 kube-proxy health; 30000-32767 NodePort.

## Cluster operations
- Packages: one repo per minor at pkgs.k8s.io: `deb [signed-by=/etc/apt/keyrings/kubernetes-apt-keyring.gpg] https://pkgs.k8s.io/core:/stable:/v1.38/deb/ /`
  in /etc/apt/sources.list.d/kubernetes.list. Key: `curl -fsSL https://pkgs.k8s.io/core:/stable:/v1.38/deb/Release.key | sudo gpg --dearmor -o /etc/apt/keyrings/kubernetes-apt-keyring.gpg`.
- Upgrade first control plane: `apt-mark unhold kubeadm && apt-get update && apt-get install -y kubeadm='1.38.x-*' && apt-mark hold kubeadm`;
  `kubeadm upgrade plan`; `kubeadm upgrade apply v1.38.x`; drain; upgrade kubelet + kubectl the same way; `systemctl daemon-reload && systemctl restart kubelet`; uncordon.
  Other control planes and workers: `kubeadm upgrade node` instead of apply.
- Install prerequisites: 2 GB RAM, 2 CPUs for control plane, swap off (or configured), unique MAC/product_uuid, `net.ipv4.ip_forward = 1`.
  cgroup driver must match (systemd): containerd 2.x `[plugins.'io.containerd.cri.v1.runtime'.containerd.runtimes.runc.options] SystemdCgroup = true`.
  Sockets: containerd /run/containerd/containerd.sock, CRI-O /var/run/crio/crio.sock, cri-dockerd /run/cri-dockerd.sock. Dockershim removed in 1.24.
- kubeadm init flags: --pod-network-cidr, --control-plane-endpoint, --apiserver-advertise-address, --cri-socket, --upload-certs.
  `kubeadm token create --print-join-command` (token TTL 24 h). `kubeadm reset`.
- etcd: backup `ETCDCTL_API=3 etcdctl --endpoints=https://127.0.0.1:2379 --cacert=/etc/kubernetes/pki/etcd/ca.crt --cert=/etc/kubernetes/pki/etcd/server.crt --key=/etc/kubernetes/pki/etcd/server.key snapshot save /backup/snap.db`.
  Check `etcdutl --write-out=table snapshot status snap.db`. Restore `etcdutl --data-dir /var/lib/etcd-restore snapshot restore snap.db`
  (`etcdctl snapshot restore` is deprecated since etcd 3.5 and gone in 3.6), then point the etcd static pod's hostPath (volume etcd-data) at the new dir.
  Quorum = floor(n/2)+1. 3 members tolerate 1 failure, 5 tolerate 2. Odd numbers.
- HA: stacked etcd (3 control plane nodes minimum) vs external etcd (3 + 3). Load balancer in front of the apiservers (TCP 6443).
- Static pods: kubelet `staticPodPath` (kubeadm: /etc/kubernetes/manifests) in /var/lib/kubelet/config.yaml; mirror pod name ends with -<nodeName>.
- Drain: `kubectl drain NODE --ignore-daemonsets [--delete-emptydir-data] [--force]`; uses the Eviction API and respects PodDisruptionBudgets.
- crictl config /etc/crictl.yaml (`runtime-endpoint: unix:///run/containerd/containerd.sock`). `kubectl debug` (ephemeral container --target, --copy-to, node/NAME).
- Kubernetes the Hard Way now targets v1.32, 4 ARM64/AMD64 machines, no cloud provider.

## Storage
- PV phases Available, Bound, Released, Failed. Reclaim Retain | Delete (Recycle deprecated). Access modes RWO (one node), ROX, RWX, RWOP (one pod, stable 1.29).
  `storageClassName: ""` = no dynamic provisioning. Expansion: grow only, needs `allowVolumeExpansion: true`. Finalizers pvc-protection / pv-protection.
- StorageClass: provisioner, parameters, reclaimPolicy (default Delete), volumeBindingMode Immediate (default) | WaitForFirstConsumer,
  default annotation `storageclass.kubernetes.io/is-default-class: "true"`; local volumes `kubernetes.io/no-provisioner`.
- StatefulSet: headless Service + serviceName, pods name-0..N-1, volumeClaimTemplates, podManagementPolicy OrderedReady | Parallel,
  updateStrategy RollingUpdate (partition) | OnDelete, persistentVolumeClaimRetentionPolicy (stable 1.32, default Retain).

## Helm and Kustomize
- Helm 4 (v4.0.0 on 12 Nov 2025); current 4.3.3. Helm 3 (3.22.2): security fixes only, ending 10 Feb 2027.
  Helm 4: server-side apply by default for new releases, `--atomic` renamed `--rollback-on-failure`, `--force` renamed `--force-replace`,
  WebAssembly plugins, OCI digest installs. Install script: get-helm-4. Chart.yaml apiVersion v2. Release state: Secrets `sh.helm.release.v1.NAME.vN`.
  Helm 2 to 3: Tiller removed, 3-way merge, release names per namespace.
- Kustomize: latest v5.8.3. `apiVersion: kustomize.config.k8s.io/v1beta1`, `kind: Kustomization`. Component: `kustomize.config.k8s.io/v1alpha1`, `kind: Component`.
  Deprecated: commonLabels (use labels), bases (use resources), patchesStrategicMerge and patchesJson6902 (use patches), vars (use replacements).
  `kubectl kustomize DIR`, `kubectl apply -k DIR`, `kustomize build DIR | kubectl apply -f -`.
- JSONPath in kubectl: no regular expressions; `range`/`end`; filter `?(@.x=="y")`; `-o custom-columns=`, `--sort-by=`.

## Added 2026-12-27 (second docs check)
- User namespaces for Pods (`hostUsers: false`): stable since v1.36, first available v1.28; opt-in per Pod.
- Image volumes (`volumes[].image.reference`, `pullPolicy`): stable since v1.36, first available v1.31; always read-only.
- ServiceCIDR (networking.k8s.io/v1): stable since v1.33.
- Topology spread: nodeAffinityPolicy defaults to Honor, nodeTaintsPolicy to Ignore; built-in defaults maxSkew 3 per hostname, 5 per zone, ScheduleAnyway.
- Lifecycle hooks: handlers exec, httpGet, sleep (tcpSocket deprecated); one-off 2 s extension when preStop overruns; events FailedPostStartHook / FailedPreStopHook.
- Helm 4 `helm list` lists every status by default and has no `-a`; `-A` is all namespaces. `--rollback-on-failure`, `--force-replace` confirmed.
- Gateway API latest release v1.7.1. VolumeSnapshot API snapshot.storage.k8s.io/v1 (CRDs, not core).
- Not confirmed by the docs read: exam reschedule cut-off (worded cautiously on the page), kubeadm swap WARNING vs ERROR wording, the `cpu:` prefix in `kubectl get hpa` TARGETS.
