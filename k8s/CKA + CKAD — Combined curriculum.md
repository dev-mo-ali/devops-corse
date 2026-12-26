Both courses are taught by Mumshad Mannambeth with KodeKloud. This combined index is based on the Udemy course curricula retrieved on 26 December 2026. It includes video lessons, articles, quizzes, labs, solution entries, references, introductions and exam practice.

| Course | Sections | Curriculum entries |
| - | -: | -: |
| CKA | 18 | 340 |
| CKAD | 15 | 214 |
| Total | 33 | 554 |

## Shared and specialized topics

**Shared:** Kubernetes architecture, Pods, YAML, ReplicaSets, Deployments, namespaces, Services, scheduling rules, resource requirements, container commands, configuration, Secrets, multi-container Pods, logs, monitoring, rolling updates, security, RBAC, admission, network policy, ingress, persistent storage, CRDs, Helm and Kustomize.

**CKA emphasis:** control plane components, detailed scheduling, DaemonSets and static Pods, autoscaling, cluster upgrades and etcd recovery, certificates, networking internals, CSI expansion, Gateway API, HA, kubeadm, cluster troubleshooting and JSONPath.

**CKAD emphasis:** image building, application probes, blue-green and canary releases, Jobs and CronJobs, StatefulSets, headless Services, application debugging and API deprecations. Shared topics may be taught under different section names.

## Detailed combined curriculum index

Each heading combines related source sections. A reference such as CKA 2.14 means course section 2, entry 14, based on the order received from Udemy. Entries with equivalent short titles inside a group are combined. Course-specific labs and solutions remain traceable. Similar ideas can appear under different headings; those are retained because they are separate source entries.

# Introduction and course orientation

**CKA §1** — Introduction

**CKAD §1** — Introduction

- Course Introduction — *CKA 1.1*

- Certification — *CKA 1.2*

- Course Release Notes — *CKA 1.3 · CKAD 1.6*

- The Kubernetes Trilogy — *CKA 1.4*

- Notes available at KodeKloud Notes — *CKA 1.5*

- Introduction — *CKAD 1.1*

- Kubernetes Series of Courses — *CKAD 1.2*

- Kubernetes for Beginners Course — *CKAD 1.3*

- Certification Details — *CKAD 1.4*

- CNCF Discount & Certification Details — *CKAD 1.5*

# Core concepts and kubectl

**CKA §2** — Core Concepts

**CKAD §2** — Core Concepts

- Core Concepts - Section Introduction — *CKA 2.1*

- Cluster Architecture — *CKA 2.2*

- Docker-vs-ContainerD — *CKA 2.3 · CKAD 2.2*

- A note on Docker deprecation — *CKA 2.4 · CKAD 2.3*

- ETCD For Beginners — *CKA 2.5*

- ETCD in Kubernetes — *CKA 2.6*

- ETCD - Commands (Optional) — *CKA 2.7*

- Kube-API Server — *CKA 2.8*

- Kube Controller Manager — *CKA 2.9*

- Kube Scheduler — *CKA 2.10*

- Kubelet — *CKA 2.11*

- Kube Proxy — *CKA 2.12*

- Pods — *CKA 2.13 · CKAD 2.4*

- Pods with YAML — *CKA 2.14 · CKAD 2.6*

- Demo - Pods with YAML — *CKA 2.15*

- Practice Test Introduction — *CKA 2.16*

- Demo: Accessing Labs — *CKA 2.17 · CKAD 2.10*

- Course setup - accessing the labs — *CKA 2.18 · CKAD 2.11*

- Lab - Pods — *CKA 2.19 · CKAD 2.12*

- Lab Solution - Pods (optional) — *CKA 2.20 · CKAD 2.13*

- Recap - ReplicaSets — *CKA 2.21 · CKAD 2.15*

- Lab - ReplicaSets — *CKA 2.22 · CKAD 2.16*

- Lab Solution - ReplicaSets (optional) — *CKA 2.23 · CKAD 2.17*

- Deployments — *CKA 2.24 · CKAD 2.18*

- Certification Tip! — *CKA 2.25*

- Lab - Deployments — *CKA 2.26 · CKAD 2.19*

- Lab Solution - Deployments (optional) — *CKA 2.27 · CKAD 2.20*

- Services — *CKA 2.28 · CKAD 2.24*

- Services Cluster IP — *CKA 2.29 · CKAD 2.25*

- Services - Loadbalancer — *CKA 2.30*

- Lab- Services — *CKA 2.31*

- Lab Solution - Services (optional) — *CKA 2.32 · CKAD 2.27*

- Namespaces — *CKA 2.33 · CKAD 2.21*

- Lab - Namespaces — *CKA 2.34 · CKAD 2.22*

- Lab Solution - Namespaces (optional) — *CKA 2.35 · CKAD 2.23*

- Imperative vs Declarative — *CKA 2.36*

- Certification Tips - Imperative Commands with Kubectl — *CKA 2.37*

- Kubectl Explain Command — *CKA 2.38 · CKAD 2.30*

- Lab - Imperative Commands — *CKA 2.39 · CKAD 2.31*

- Lab Solution - Imperative Commands (optional) — *CKA 2.40 · CKAD 2.32*

- Kubectl Apply Command — *CKA 2.41*

- Here's some inspiration to keep going — *CKA 2.42 · CKAD 2.33*

- A Quick Reminder — *CKA 2.43 · CKAD 2.34*

- Reference Notes for lectures and labs — *CKA 2.44*

- Recap - Kubernetes Architecture — *CKAD 2.1*

- YAML Basics — *CKAD 2.5*

- Recap - Demo - Creating Pods with YAML — *CKAD 2.7*

- Note! — *CKAD 2.8*

- Introduction to Kubernetes Practice Test — *CKAD 2.9*

- Edit Pods — *CKAD 2.14*

- Lab - Kubernetes Services — *CKAD 2.26*

- Certification Tip: Imperative Commands — *CKAD 2.28*

- Certification Tip: Formatting Output with kubectl — *CKAD 2.29*

# Scheduling and admission

**CKA §3** — Scheduling

- Scheduling - Section Introduction — *CKA 3.1*

- Manual Scheduling — *CKA 3.2*

- Lab- Manual Scheduling — *CKA 3.3*

- Lab Solution -  Manual Scheduling (optional) — *CKA 3.4*

- Labels and Selectors — *CKA 3.5*

- Lab - Labels and Selectors — *CKA 3.6*

- Lab Solution : Labels and Selectors : (Optional) — *CKA 3.7*

- Taints and Tolerations — *CKA 3.8*

- Lab - Taints and Tolerations — *CKA 3.9*

- Lab Solution -  Taints and Tolerations (Optional) — *CKA 3.10*

- Node Selectors — *CKA 3.11*

- Node Affinity — *CKA 3.12*

- Lab - Node Affinity — *CKA 3.13*

- Lab Solution - Node Affinity (Optional) — *CKA 3.14*

- Taints and Tolerations vs Node Affinity — *CKA 3.15*

- Resource Requirements — *CKA 3.16*

- A quick note on editing Pods and Deployments — *CKA 3.17*

- Lab - Resource Limits — *CKA 3.18*

- Lab Solution - Resource Limits — *CKA 3.19*

- DaemonSets — *CKA 3.20*

- Lab - DaemonSets — *CKA 3.21*

- Lab Solution - DaemonSets (optional) — *CKA 3.22*

- Static Pods — *CKA 3.23*

- Lab - Static Pods — *CKA 3.24*

- Lab Solution - Static Pods (Optional) — *CKA 3.25*

- Priority Classes — *CKA 3.26*

- Lab - Priority Classes — *CKA 3.27*

- Multiple Schedulers — *CKA 3.28*

- Lab - Multiple Schedulers — *CKA 3.29*

- Lab Solution - Multiple Scheduler — *CKA 3.30*

- Configuring Scheduler Profiles — *CKA 3.31*

- References — *CKA 3.32*

- (2025 Updates)Admission Controllers — *CKA 3.33*

- (2025 Updates)Lab – Admission Controllers — *CKA 3.34*

- (2025 Updates)Lab Solution: Admission Controllers — *CKA 3.35*

- (2025 Updates)Validating and Mutating Admission Controllers — *CKA 3.36*

- (2025 Updates)Lab  – Validating and Mutating Admission Controllers — *CKA 3.37*

- (2025 Updates)Lab Solution: Validating and Mutating Admission Controllers — *CKA 3.38*

# Configuration, containers, application lifecycle and scaling

**CKA §5** — Application Lifecycle Management

**CKAD §3** — Configuration

**CKAD §4** — Multi-Container Pods

- Application Lifecycle Management - Section Introduction — *CKA 5.1*

- Rolling Updates and Rollbacks — *CKA 5.2*

- Lab - Rolling Updates and Rollbacks — *CKA 5.3*

- Lab Solution: Rolling update — *CKA 5.4*

- Configure Applications — *CKA 5.5*

- Commands and Arguments in Docker — *CKA 5.6 · CKAD 3.3*

- Commands and Arguments in Kubernetes — *CKA 5.7 · CKAD 3.4*

- Lab - Commands and Arguments — *CKA 5.8 · CKAD 3.6*

- Lab Solution -  Commands and Arguments (Optional) — *CKA 5.9 · CKAD 3.7*

- Configure Environment Variables in Applications — *CKA 5.10*

- Configuring ConfigMaps in Applications — *CKA 5.11*

- Lab: Env Variables — *CKA 5.12*

- Lab Solution -  Env Variables (Optional) — *CKA 5.13*

- Secrets — *CKA 5.14 · CKAD 3.12*

- Lab - Secrets — *CKA 5.15 · CKAD 3.14*

- Additional Resource — *CKA 5.16 · CKAD 3.15*

- Lab Solution -  Secrets (Optional) — *CKA 5.17 · CKAD 3.16*

- Demo: Encrypting Secret Data at Rest — *CKA 5.18 · CKAD 3.17*

- A Note on Secrets — *CKA 5.19*

- Multi Container Pods — *CKA 5.20 · CKAD 4.1*

- Multi container Pods Design Pattern — *CKA 5.21*

- Lab - Multi Container Pods — *CKA 5.22 · CKAD 4.3*

- Lab Solution - Multi Container Pods — *CKA 5.23*

- InitContainers — *CKA 5.24 · CKAD 4.4*

- Lab - Init Containers — *CKA 5.25 · CKAD 4.5*

- Lab Solution - Init Containers (Optional) — *CKA 5.26 · CKAD 4.6*

- Self Healing Applications — *CKA 5.27*

- (2025 Updates) Introduction to Autoscaling? — *CKA 5.28*

- (2025 Updates) Horizontal Pod Autoscaler (HPA)? — *CKA 5.29*

- (2025 Updates) Lab - Manual Scaling? — *CKA 5.30*

- (2025 Updates) Lab Solution - Manual Scaling? — *CKA 5.31*

- (2025 Updates) Lab - HPA? — *CKA 5.32*

- (2025 Updates) Lab Solution - HPA? — *CKA 5.33*

- (2025 Updates) In-Place Resize of Pods? — *CKA 5.34*

- (2025 Updates) Vertical Pod Autoscaling (VPA)? — *CKA 5.35*

- (2025 Updates) Lab - Install VPA? — *CKA 5.36*

- (2025 Updates) Lab Solution - Install VPA? — *CKA 5.37*

- (2025 Updates) Lab - Modifying CPU resources in VPA? — *CKA 5.38*

- (2025 Updates) Lab Solution- Modifying CPU resources in VPA? — *CKA 5.39*

- Define, build and modify container images — *CKAD 3.1*

- Lab - Docker Images — *CKAD 3.2*

- A quick note on editing Pods and Deployments — *CKAD 3.5*

- Environment Variables — *CKAD 3.8*

- ConfigMaps — *CKAD 3.9*

- Lab - ConfigMaps — *CKAD 3.10*

- Solution: ConfigMaps (Optional) — *CKAD 3.11*

- A quick note about Secrets! — *CKAD 3.13*

- Pre-requisite - Security in Docker — *CKAD 3.18*

- Security Contexts — *CKAD 3.19*

- Lab - Security Contexts — *CKAD 3.20*

- Solution: Security Contexts — *CKAD 3.21*

- Resource Requirements — *CKAD 3.22*

- Lab - Resource Requirements — *CKAD 3.23*

- Solution: Resource Requirements — *CKAD 3.24*

- Service Account — *CKAD 3.25*

- Lab - Service Acccount — *CKAD 3.26*

- Solution: Service Account — *CKAD 3.27*

- Stay Updated! — *CKAD 3.28*

- Taints and Tolerations — *CKAD 3.29*

- Lab - Taints and Toleration — *CKAD 3.30*

- Solution - Taints and Tolerations (Optional) — *CKAD 3.31*

- Node Selectors Logging — *CKAD 3.32*

- Node Affinity — *CKAD 3.33*

- Lab - Node Affinity — *CKAD 3.34*

- Solution -  Node Affinity (Optional) — *CKAD 3.35*

- Taints & Tolerations vs Node Affinity — *CKAD 3.36*

- Practice Test — *CKAD 3.37*

- Certification Tips - Student Tips — *CKAD 3.38*

- If you like it, Share it! — *CKAD 3.39*

- Multi-container Pods Design Patterns — *CKAD 4.2*

# Observability, logging and monitoring

**CKA §4** — Logging & Monitoring

**CKAD §5** — Observability

- Logging and Monitoring - Section Introduction — *CKA 4.1*

- Monitor Cluster Components — *CKA 4.2*

- Lab - Monitoring Cluster Components — *CKA 4.3*

- Lab Solution: Monitor Cluster Components — *CKA 4.4*

- Managing Application Logs — *CKA 4.5*

- Lab - Monitor Application Logs — *CKA 4.6*

- Lab Solution: Logging : (Optional) — *CKA 4.7 · CKAD 5.7*

- Readiness and Liveness Probes — *CKAD 5.1*

- Liveness Probes — *CKAD 5.2*

- Lab -  Readiness Probes — *CKAD 5.3*

- Solution: Readiness and Liveness Probes — *CKAD 5.4*

- Logging — *CKAD 5.5*

- Lab - Logging — *CKAD 5.6*

- Monitor and Debug Applications — *CKAD 5.8*

- Lab - Monitoring — *CKAD 5.9*

- Solution - Monitoring (optional) — *CKAD 5.10*

# Pod design and deployment strategies

**CKAD §6** — POD Design

- Labels, Selectors and Annotations — *CKAD 6.1*

- Lab - Labels, Selectors and Annotations — *CKAD 6.2*

- Solution - Labels and Selectors (optional) — *CKAD 6.3*

- Rolling Updates & Rollbacks in Deployments — *CKAD 6.4*

- Updating a Deployment — *CKAD 6.5*

- Lab - Rolling Updates & Rollbacks — *CKAD 6.6*

- Solution - Rolling Updates (Optional) — *CKAD 6.7*

- Deployment Strategy - Blue Green — *CKAD 6.8*

- Deployment Strategy - Canary — *CKAD 6.9*

- Lab - Deployment strategies — *CKAD 6.10*

- Solution: Deployment strategies — *CKAD 6.11*

- Jobs — *CKAD 6.12*

- CronJobs — *CKAD 6.13*

- Lab - Jobs & CronJobs — *CKAD 6.14*

- Solution - Jobs and Cronjobs (optional) — *CKAD 6.15*

# Security, RBAC and extensibility

**CKA §7** — Security

**CKAD §9** — Security

- Security - Section Introduction — *CKA 7.1*

- Kubernetes Security Primitives — *CKA 7.2 · CKAD 9.1*

- Authentication — *CKA 7.3 · CKAD 9.2*

- TLS Introduction — *CKA 7.4*

- TLS Basics — *CKA 7.5*

- TLS in Kubernetes — *CKA 7.6*

- TLS in Kubernetes - Certificate Creation — *CKA 7.7*

- View Certificate Details — *CKA 7.8*

- Resource: Download Kubernetes Certificate Health Check Spreadsheet — *CKA 7.9*

- Lab - View Certificates — *CKA 7.10*

- Lab Solution - View Certification Details — *CKA 7.11*

- Certificates API — *CKA 7.12*

- Lab - Certificates API — *CKA 7.13*

- Lab Solution - Certificates API — *CKA 7.14*

- KubeConfig — *CKA 7.15 · CKAD 9.5*

- Lab - KubeConfig — *CKA 7.16 · CKAD 9.6*

- Lab Solution - KubeConfig — *CKA 7.17 · CKAD 9.7*

- Persistent Key/Value Store — *CKA 7.18*

- API Groups — *CKA 7.19 · CKAD 9.8*

- Authorization — *CKA 7.20 · CKAD 9.9*

- Role Based Access Controls — *CKA 7.21 · CKAD 9.10*

- Lab - Role-Based Access Controls — *CKA 7.22 · CKAD 9.11*

- Lab Solution - Role-Based Access Controls — *CKA 7.23 · CKAD 9.12*

- Cluster Roles — *CKA 7.24 · CKAD 9.13*

- Lab - Cluster Roles — *CKA 7.25 · CKAD 9.14*

- Lab Solution - Cluster Roles — *CKA 7.26 · CKAD 9.15*

- Service Accounts — *CKA 7.27*

- Lab: Service Accounts — *CKA 7.28*

- Lab Solution:  Service Accounts — *CKA 7.29*

- Image Security — *CKA 7.30*

- Lab - Image Security — *CKA 7.31*

- Lab Solution - Image Security — *CKA 7.32*

- Pre-requisite - Security in Docker — *CKA 7.33*

- Security Contexts — *CKA 7.34*

- Lab - Security Contexts — *CKA 7.35*

- Lab Solution -  Security Contexts — *CKA 7.36*

- Network Policy — *CKA 7.37*

- Developing network policies — *CKA 7.38*

- Lab - Network Policy — *CKA 7.39*

- Lab Solution -  Network Policies (optional) — *CKA 7.40*

- Kubectx and Kubens - Command Line Utilities — *CKA 7.41*

- (2025 Updates)Custom Resource Definition (CRD) — *CKA 7.42*

- (2025 Updates) Lab - Custom Resource Definition — *CKA 7.43 · CKAD 9.27*

- (2025 Updates) Lab Solution- Custom Resource Definition — *CKA 7.44*

- (2025 Updates) Custom Controllers — *CKA 7.45 · CKAD 9.28*

- (2025 Updates) Operator Framework — *CKA 7.46 · CKAD 9.29*

- Article on Setting up Basic Authentication — *CKAD 9.3*

- Important Updates — *CKAD 9.4*

- Admission Controllers — *CKAD 9.16*

- Labs - Admission Controllers — *CKAD 9.17*

- Solution: Admission Controllers — *CKAD 9.18*

- Validating and Mutating Admission Controllers — *CKAD 9.19*

- Labs - Validating and Mutating Admission Controllers — *CKAD 9.20*

- Solution: Validating and Mutating Admission Controllers — *CKAD 9.21*

- API Versions — *CKAD 9.22*

- API Deprecations — *CKAD 9.23*

- Lab - API Versions/Deprecations — *CKAD 9.24*

- Solution: API Versions/Deprecations — *CKAD 9.25*

- Custom Resource Definition — *CKAD 9.26*

# Storage and state persistence

**CKA §8** — Storage

**CKAD §8** — State Persistence

- Storage - Section Introduction — *CKA 8.1*

- Docker Storage - Introduction — *CKA 8.2*

- Storage in Docker — *CKA 8.3 · CKAD 8.2*

- Volume Driver Plugins in Docker — *CKA 8.4 · CKAD 8.3*

- Container Storage Interface — *CKA 8.5*

- Lab - CSI Volume Expansion — *CKA 8.6*

- Lab Solution - CSI Volume Expansion — *CKA 8.7*

- Volumes — *CKA 8.8*

- Persistent Volumes — *CKA 8.9 · CKAD 8.5*

- Persistent Volume Claims — *CKA 8.10 · CKAD 8.6*

- Using PVCs in Pods — *CKA 8.11 · CKAD 8.7*

- Lab - Persistent Volume Claims — *CKA 8.12*

- Lab Solution - Persistent Volumes and Persistent Volume Claims — *CKA 8.13*

- Application Configuration — *CKA 8.14*

- Additional Topics — *CKA 8.15*

- Storage Class — *CKA 8.16*

- Lab - Storage Class — *CKA 8.17 · CKAD 8.13*

- Lab Solution - Storage Class — *CKA 8.18*

- Introduction to Docker Storage — *CKAD 8.1*

- Volumes in Kubernetes — *CKAD 8.4*

- Volumes Quiz — *CKAD 8.8*

- Lab - Persistent Volumes — *CKAD 8.9*

- Solution -  Persistent Volume and Persistent Volume Claims (Optional) — *CKAD 8.10*

- Note on optional topics — *CKAD 8.11*

- Storage Classes — *CKAD 8.12*

- Why Stateful Sets? — *CKAD 8.14*

- Stateful Sets Introduction — *CKAD 8.15*

- Headless Services — *CKAD 8.16*

- Storage in StatefulSets — *CKAD 8.17*

# Networking, services, ingress and Gateway API

**CKA §9** — Networking

**CKAD §7** — Services & Networking

- Networking - Introduction — *CKA 9.1*

- Prerequisite Switching, Routing, Gateways CNI in Kubernetes — *CKA 9.2*

- Prerequisite DNS — *CKA 9.3*

- Prerequisite - CoreDNS — *CKA 9.4*

- Prerequisite Network Namespaces — *CKA 9.5*

- FAQ — *CKA 9.6*

- Prerequisite Docker Networking — *CKA 9.7*

- Prerequisite CNI — *CKA 9.8*

- Cluster Networking — *CKA 9.9*

- Important Note about CNI and CKA Exam — *CKA 9.10*

- Lab - Explore Environment — *CKA 9.11*

- Lab Solution - Explore Environment (optional) — *CKA 9.12*

- Pod Networking — *CKA 9.13*

- CNI in kubernetes — *CKA 9.14*

- Lab - CNI — *CKA 9.15*

- Lab Solution - Explore CNI (optional) — *CKA 9.16*

- ipam weave — *CKA 9.17*

- Lab - Networking CNIs — *CKA 9.18*

- Lab Solution - Networking CNIs — *CKA 9.19*

- Service Networking — *CKA 9.20*

- Lab - Service Networking — *CKA 9.21*

- Lab Solution - Service Networking (optional) — *CKA 9.22*

- DNS in kubernetes — *CKA 9.23*

- CoreDNS in Kubernetes — *CKA 9.24*

- Lab - CoreDNS in Kubernetes — *CKA 9.25*

- Lab Solution -  Explore DNS (optional) — *CKA 9.26*

- Ingress — *CKA 9.27*

- Article: Ingress — *CKA 9.28 · CKAD 7.6*

- Ingress - Annotations and rewrite-target — *CKA 9.29*

- Lab - CKA Ingress Networking - 1 — *CKA 9.30*

- Lab Solution -  Ingress Networking 1  - (optional) — *CKA 9.31 · CKAD 7.8*

- Lab - CKA Ingress Networking - 2 — *CKA 9.32*

- Lab Solution - Ingress Networking - 2 (optional) — *CKA 9.33 · CKAD 7.10*

- Introduction to Gateway API (2025 updates) — *CKA 9.34*

- Practical Guide to Gateway API (2025 Updates) — *CKA 9.35*

- (2025 Updates) Lab - Gateway API (2025 Updates) — *CKA 9.36*

- Network Policies — *CKAD 7.1*

- Developing network policies — *CKAD 7.2*

- Lab - Network Policies — *CKAD 7.3*

- Solution - Network Policies (optional) — *CKAD 7.4*

- Ingress Networking — *CKAD 7.5*

- Lab - Ingress Networking - 1 — *CKAD 7.7*

- Lab - Ingress Networking - 2 — *CKAD 7.9*

- FAQ - What is the rewrite-target option? — *CKAD 7.11*

# Cluster maintenance and recovery

**CKA §6** — Cluster Maintenance

- Cluster Maintenance - Section Introduction — *CKA 6.1*

- OS Upgrades — *CKA 6.2*

- Lab - OS Upgrades — *CKA 6.3*

- Lab Solution - OS Upgrades  (optional) — *CKA 6.4*

- Kubernetes Releases — *CKA 6.5*

- References — *CKA 6.6 · CKA 6.16*

- Cluster Upgrade Introduction — *CKA 6.7*

- Demo - Cluster upgrade — *CKA 6.8*

- Lab - Cluster Upgrade — *CKA 6.9*

- Lab Solution: Cluster Upgrade — *CKA 6.10*

- Backup and Restore Methods — *CKA 6.11*

- Working with ETCDCTL and ETCDUTL — *CKA 6.12*

- Lab - Backup and Restore Methods — *CKA 6.13*

- Lab Solution - Backup and Restore Methods — *CKA 6.14*

- Certification Exam Tip! — *CKA 6.15*

# Cluster design, high availability and installation

**CKA §10** — Design and Install a Kubernetes Cluster

**CKA §11** — Install "Kubernetes the kubeadm way"

- Design a Kubernetes Cluster — *CKA 10.1*

- Choosing Kubernetes Infrastructure — *CKA 10.2*

- Configure High Availability — *CKA 10.3*

- ETCD in HA — *CKA 10.4*

- Important Update: Kubernetes the Hard Way — *CKA 10.5*

- Deployment With kubeadm - Introduction — *CKA 11.1*

- Resources — *CKA 11.2*

- Deployment With Kubeadm - Provision VMs With Vagrant — *CKA 11.3*

- Demo - Deployment with Kubeadm — *CKA 11.4*

- Lab - Deploy a Kubernetes Cluster using Kubeadm — *CKA 11.5*

- Lab Solution - Deploy a Kubernetes Cluster using kubeadm : (Optional) — *CKA 11.6*

# Helm

**CKA §12** — (2025 Updates)Helm Basics

**CKAD §10** — Helm Fundamentals

- Helm - Introduction — *CKA 12.1 · CKAD 10.1*

- Installation and Configuration — *CKA 12.2*

- Lab: Installing Helm — *CKA 12.3*

- Lab Solution: Installing Helm — *CKA 12.4*

- A Quick Note on Helm2 vs Helm3 — *CKA 12.5*

- Helm Components — *CKA 12.6*

- Helm Charts — *CKA 12.7*

- Working With Helm - Basics — *CKA 12.8*

- Customizing Chart Parameters — *CKA 12.9*

- Lab: Using Helm to Deploy a chart — *CKA 12.10*

- Lab Solution: Using Helm to Deploy a chart — *CKA 12.11*

- Lifecycle Management With Helm — *CKA 12.12*

- Lab: Upgrading a Helm Chart — *CKA 12.13*

- Lab Solution : Upgrading a Helm Chart — *CKA 12.14*

- Install Helm — *CKAD 10.2*

- Labs - Install Helm — *CKAD 10.3*

- Solution: Install Helm — *CKAD 10.4*

- Helm Concepts — *CKAD 10.5*

- Labs - Helm Concepts — *CKAD 10.6*

- Solution: Helm Concepts — *CKAD 10.7*

# Kustomize

**CKA §13** — (2025 Updates)Kustomize Basics

**CKAD §11** — (2025 Updates) Kustomize Basics

- Kustomize Problem Statement and Ideology — *CKA 13.1*

- Kustomize vs Helm — *CKA 13.2 · CKAD 11.2*

- Installation/Setup — *CKA 13.3 · CKAD 11.3*

- The kustomization.yaml File — *CKA 13.4*

- Kustomize Output — *CKA 13.5 · CKAD 11.5*

- Kustomize ApiVersion & Kind — *CKA 13.6 · CKAD 11.6*

- Managing Directories — *CKA 13.7 · CKAD 11.7*

- Managing Directories Demo — *CKA 13.8 · CKAD 11.8*

- Lab: Managing Directories — *CKA 13.9*

- Lab Solution: Managing Directories — *CKA 13.10*

- Common Transformers — *CKA 13.11 · CKAD 11.10*

- Image Transformers — *CKA 13.12 · CKAD 11.11*

- Transformers Demo — *CKA 13.13 · CKAD 11.12*

- Lab: Transformers — *CKA 13.14 · CKAD 11.13*

- Lab Solution: Transformers — *CKA 13.15*

- Patches Intro — *CKA 13.16 · CKAD 11.14*

- Different Types of Patches — *CKA 13.17 · CKAD 11.15*

- Patches Dictionary — *CKA 13.18 · CKAD 11.16*

- Patches List — *CKA 13.19 · CKAD 11.17*

- Lab: Patches — *CKA 13.20 · CKAD 11.18*

- Lab solution: Patches — *CKA 13.21*

- Overlays — *CKA 13.22 · CKAD 11.19*

- Lab: Overlay — *CKA 13.23 · CKAD 11.20*

- Lab Solution: Overlay — *CKA 13.24*

- Components — *CKA 13.25 · CKAD 11.21*

- Lab: Components — *CKA 13.26 · CKAD 11.22*

- Lab Solution: Components — *CKA 13.27*

- Kustomize Problem Statement & idealogy — *CKAD 11.1*

- kustomization.yaml file — *CKAD 11.4*

- Lab - Managing Directories(Kustomize) — *CKAD 11.9*

# Troubleshooting

**CKA §14** — Troubleshooting

- Troubleshooting - Section Introduction — *CKA 14.1*

- Application Failure — *CKA 14.2*

- Lab - Application Failure — *CKA 14.3*

- Lab Solution - Application Failure : (Optional) — *CKA 14.4*

- Control Plane Failure — *CKA 14.5*

- Lab - Control Plane Failure — *CKA 14.6*

- Lab Solution - Control Plane Failure : (Optional) — *CKA 14.7*

- Worker Node Failure — *CKA 14.8*

- Lab - Worker Node Failure — *CKA 14.9*

- Lab Solution - Worker Node Failure : (Optional) — *CKA 14.10*

- Network Troubleshooting — *CKA 14.11*

- Lab - Troubleshoot Network — *CKA 14.12*

- Lab Solution- Troubleshoot Network — *CKA 14.13*

# JSONPath and kubectl formatting

**CKA §15** — Other Topics

- Pre-Requisites - JSON PATH — *CKA 15.1*

- JSON Path in Kubernetes — *CKA 15.2*

- Lab: JSON Path in Kubernetes — *CKA 15.3*

- Lab Solution: JSON Path in Kubernetes (Q1-7) — *CKA 15.4*

- Lab Solution: JSON Path in Kubernetes (Q8) — *CKA 15.5*

# Challenges, certification and exam practice

**CKA §16** — Lightning Labs

**CKA §17** — Mock Exams

**CKA §18** — Bonus Section

**CKAD §12** — Additional Practice - Kubernetes Challenges (Optional)

**CKAD §13** — Certification Tips

**CKAD §14** — Lightning Labs

**CKAD §15** — Mock Exams

- Lightning Lab Introduction — *CKA 16.1*

- Lightning Lab - 1 — *CKA 16.2 · CKAD 14.2*

- Lab Solution: Lightning Lab 1 - Q1 — *CKA 16.3*

- Lab Solution: Lightning Lab 1 - Q2 — *CKA 16.4*

- Lab Solution: Lightning Lab 1 - Q3 — *CKA 16.5*

- Lab Solution: Lightning Lab 1 - Q4 — *CKA 16.6*

- Lab Solution: Lightning Lab 1 - Q5 — *CKA 16.7*

- Lab Solution: Lightning Lab 1 - Q6 — *CKA 16.8*

- Lab Solution: Lightning Lab 1 - Q7 — *CKA 16.9*

- Mock Exam - 1 — *CKA 17.1 · CKAD 15.1*

- Solution - Mock Exam -1 (Optional) — *CKA 17.2*

- Mock Exam - 2 — *CKA 17.3 · CKAD 15.3*

- Mock Exam - 2 - Solution : (Optional) — *CKA 17.4 · CKAD 15.4*

- Mock Exam - 3 — *CKA 17.5*

- Mock Exam - 3 - Solution : (Optional) — *CKA 17.6*

- Bonus Lecture — *CKA 18.1 · CKAD 15.5 · CKAD 15.9*

- Frequently Asked Questions! — *CKA 18.2*

- More Certification Tips! — *CKA 18.3*

- Conclusion — *CKA 18.4*

- What's Next? — *CKA 18.5 · CKAD 15.7*

- Kubernetes Update and Project Videos - Your Essential Guide — *CKA 18.6 · CKAD 12.2 · CKAD 15.8*

- Kubernetes Challenges — *CKAD 12.1*

- Time Management — *CKAD 13.1*

- Additional Tips — *CKAD 13.2*

- Introduction - Lightning Labs — *CKAD 14.1*

- Solution: Lightning Lab1 — *CKAD 14.3*

- Lightning Lab - 2 — *CKAD 14.4*

- Solution: Lightning Lab - 2 — *CKAD 14.5*

- Mock Exam -1 (Solution) — *CKAD 15.2*

- Register for Certification — *CKAD 15.6*

## Sources

- [CKA with Practice Tests](https://www.udemy.com/course/certified-kubernetes-administrator-with-practice-tests/)

- [CKAD with Tests](https://www.udemy.com/course/certified-kubernetes-application-developer/)

Udemy course catalog access was available; personal enrollment and lesson completion were not verified. The course catalog may be updated after retrieval.
