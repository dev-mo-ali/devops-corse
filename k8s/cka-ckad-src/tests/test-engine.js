// node test-engine.js : loads the K helpers from shell.html and the engine, then runs kubectl scenarios.
const fs = require('fs'), path = require('path');
global.window = global;
global.document = { createElement: () => ({}), getElementById: () => null };
global.localStorage = { getItem: () => null, setItem: () => {} };
const shell = fs.readFileSync(path.join(__dirname, '..', 'shell.html'), 'utf8');
const m = shell.match(/<script>\s*\/\* ───────── shared helpers[\s\S]*?<\/script>/);
eval(m[0].replace(/^<script>/, '').replace(/<\/script>$/, ''));
eval(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'assets', 'k8s-sim-engine.js'), 'utf8'));

let failed = 0;
const c = new K8sSim.Cluster({ metrics: true });
const adv = n => { for (let i = 0; i < n; i++) { c.skew += 700; c.tick(); } };
const run = (line, quiet) => { const out = c.run(line); if (!quiet) console.log('$ ' + line + '\n' + out + '\n'); return out; };
const expect = (line, re) => { const out = c.run(line); if (!re.test(out)) { failed++; console.log('FAIL $ ' + line + '\n  wanted ' + re + '\n  got: ' + out + '\n'); } return out; };

// YAML round trip
const y = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: api   # comment
  labels: {app: api, tier: "web"}
spec:
  replicas: 2
  selector:
    matchLabels:
      app: api
  template:
    metadata:
      labels:
        app: api
    spec:
      containers:
      - name: api
        image: nginx:1.27
        ports:
        - containerPort: 80
        env:
        - name: MODE
          value: "prod"
        command: ["sh", "-c", "sleep 3600"]
---
apiVersion: v1
kind: Service
metadata:
  name: api
spec:
  selector:
    app: api
  ports:
  - port: 80
    targetPort: 80
`;
const docs = K.parseYaml(y);
if (docs.length !== 2 || docs[0].spec.template.spec.containers[0].env[0].value !== 'prod' || docs[0].metadata.labels.tier !== 'web' || docs[0].spec.template.spec.containers[0].command[2] !== 'sleep 3600' || docs[1].spec.ports[0].targetPort !== 80) { failed++; console.log('FAIL yaml parse', JSON.stringify(docs, null, 1)); }
const back = K.parseYaml(K.yaml(docs[0]));
if (JSON.stringify(back[0]) !== JSON.stringify(docs[0])) { failed++; console.log('FAIL yaml round trip\n' + K.yaml(docs[0])); }

run('kubectl get nodes');
run('kubectl get pods -n kube-system');
expect('kubectl get pods', /No resources found in default namespace/);
expect('kubectl run web --image=nginx', /pod\/web created/);
adv(7);
expect('kubectl get pods -o wide', /web\s+1\/1\s+Running\s+0\s+\S+\s+10\.244\.\d+\.\d+\s+node0[12]/);
expect('kubectl run bad --image=nginx:doesnotexist', /created/);
expect('kubectl run bb --image=busybox', /created/);
expect('kubectl run sl --image=busybox -- sleep 3600', /created/);
expect('kubectl run once --image=busybox --restart=Never -- echo hello', /created/);
adv(12);
run('kubectl get pods');
expect('kubectl get pod bad', /ImagePullBackOff|ErrImagePull/);
expect('kubectl get pod bb', /CrashLoopBackOff|Completed/);
expect('kubectl get pod sl', /Running/);
expect('kubectl get pod once', /Completed/);
expect('kubectl logs once', /hello/);
expect('kubectl logs bad', /trying and failing to pull image/);
run('kubectl describe pod bad');
expect('kubectl run web --image=nginx --dry-run=client -o yaml', /kind: Pod[\s\S]*run: web[\s\S]*image: nginx/);
run('kubectl run web2 --image=nginx --port=80 --dry-run=client -o yaml > web2.yaml');
expect('cat web2.yaml', /containerPort: 80/);
expect('kubectl apply -f web2.yaml', /pod\/web2 created/);
expect('kubectl apply -f web2.yaml', /pod\/web2 unchanged/);
expect('kubectl create deployment shop --image=nginx:1.27 --replicas=4', /deployment.apps\/shop created/);
adv(8);
run('kubectl get deploy,rs,pods -l app=shop');
expect('kubectl get deploy shop', /shop\s+4\/4\s+4\s+4/);
expect('kubectl expose deployment shop --port=80', /service\/shop exposed/);
expect('kubectl get endpoints shop', /10\.244\.\d+\.\d+:80,/);
expect('kubectl exec sl -- wget -qO- shop', /Welcome to nginx/);
expect('kubectl exec sl -- nslookup shop', /shop\.default\.svc\.cluster\.local/);
expect('kubectl exec sl -- wget -qO- nothere', /bad address/);
expect('kubectl exec sl -- cat /etc/resolv.conf', /ndots:5/);
expect('kubectl set image deployment/shop nginx=nginx:1.29', /image updated/);
adv(1); run('kubectl get rs -l app=shop');
expect('kubectl rollout status deployment/shop', /Waiting for deployment/);
adv(25);
expect('kubectl rollout status deployment/shop', /successfully rolled out/);
run('kubectl rollout history deployment/shop');
expect('kubectl set image deployment/shop nginx=nginx:broken', /image updated/);
adv(20);
run('kubectl get pods -l app=shop');
expect('kubectl get deploy shop', /shop\s+3\/4\s+2\s+3/);
expect('kubectl rollout undo deployment/shop', /rolled back/);
adv(20);
expect('kubectl get deploy shop', /shop\s+4\/4\s+4\s+4/);
expect('kubectl rollout history deployment/shop', /REVISION[\s\S]*2[\s\S]*3[\s\S]*4|1[\s\S]*3[\s\S]*4/);
expect('kubectl scale deployment shop --replicas=2', /scaled/);
adv(6);
expect('kubectl get pods -l app=shop --no-headers | wc -l', /^2$/);
// self healing
const victim = c.run('kubectl get pods -l app=shop -o name').split('\n')[0];
expect('kubectl delete ' + victim, /deleted/);
adv(6);
expect('kubectl get pods -l app=shop --no-headers | wc -l', /^2$/);
// taints, cordon, drain
expect('kubectl taint nodes node01 env=prod:NoSchedule', /node\/node01 tainted/);
expect('kubectl cordon node02', /cordoned/);
expect('kubectl run homeless --image=nginx', /created/);
adv(3);
expect('kubectl get pod homeless', /Pending/);
expect('kubectl describe pod homeless', /FailedScheduling[\s\S]*untolerated taint/);
expect('kubectl uncordon node02', /uncordoned/);
adv(4);
expect('kubectl get pod homeless -o wide', /Running[\s\S]*node02/);
expect('kubectl drain node02', /cannot delete DaemonSet-managed Pods[\s\S]*cannot delete Pods that declare no controller/);
expect('kubectl drain node02 --ignore-daemonsets --force', /node\/node02 drained/);
expect('kubectl taint nodes node01 env=prod:NoSchedule-', /untainted/);
adv(8);
run('kubectl get pods -o wide');
expect('kubectl get nodes', /node02\s+Ready,SchedulingDisabled/);
// config
expect('kubectl create configmap app-cfg --from-literal=COLOR=green', /configmap\/app-cfg created/);
expect('kubectl create secret generic db --from-literal=password=s3cret', /secret\/db created/);
expect('kubectl get secret db -o yaml', /password: czNjcmV0/);
c.files.set('controlplane:/root/envpod.yaml', `apiVersion: v1
kind: Pod
metadata:
  name: envpod
spec:
  containers:
  - name: app
    image: nginx
    envFrom:
    - configMapRef:
        name: app-cfg
    env:
    - name: PW
      valueFrom:
        secretKeyRef:
          name: db
          key: password
    - name: MISSING
      valueFrom:
        configMapKeyRef:
          name: nope
          key: x
`);
expect('kubectl apply -f envpod.yaml', /created/);
adv(5);
expect('kubectl get pod envpod', /CreateContainerConfigError/);
expect('kubectl create configmap nope --from-literal=x=1', /created/);
adv(4);
expect('kubectl exec envpod -- env', /COLOR=green[\s\S]*PW=s3cret[\s\S]*MISSING=1/);
// namespaces
expect('kubectl create ns dev', /namespace\/dev created/);
expect('kubectl -n dev create deployment api --image=httpd', /created/);
expect('kubectl config set-context --current --namespace=dev', /modified/);
adv(6);
expect('kubectl get pods', /api-/);
expect('kubectl expose deploy api --port=8080 --target-port=80 --type=NodePort', /exposed/);
expect('kubectl get svc api', /NodePort[\s\S]*8080:3\d{4}\/TCP/);
run('kubectl -n default run sl --image=busybox -- sleep 3600', true); adv(5);
expect('kubectl -n default exec sl -- wget -qO- api.dev:8080', /It works/);
expect('kubectl -n default exec sl -- wget -qO- api:8080', /bad address/);
expect('kubectl config set-context --current --namespace=default', /modified/);
// apiVersion errors
c.files.set('controlplane:/root/wrong.yaml', 'apiVersion: v1\nkind: Deployment\nmetadata:\n  name: x\nspec:\n  replicas: 1\n');
expect('kubectl apply -f wrong.yaml', /no matches for kind "Deployment" in version "v1"/);
c.files.set('controlplane:/root/sel.yaml', 'apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: x\nspec:\n  selector:\n    matchLabels:\n      app: a\n  template:\n    metadata:\n      labels:\n        app: b\n    spec:\n      containers:\n      - name: c\n        image: nginx\n');
expect('kubectl apply -f sel.yaml', /`selector` does not match template `labels`/);
// static pods and control plane
expect('ls /etc/kubernetes/manifests', /etcd\.yaml\nkube-apiserver\.yaml\nkube-controller-manager\.yaml\nkube-scheduler\.yaml/);
expect('kubectl -n kube-system delete pod kube-scheduler-controlplane', /deleted/);
adv(4);
expect('kubectl -n kube-system get pod kube-scheduler-controlplane', /Running/);
run('mv /etc/kubernetes/manifests/kube-scheduler.yaml /tmp/');
adv(3);
expect('kubectl -n kube-system get pods', /^(?![\s\S]*kube-scheduler)/);
expect('kubectl run waits --image=nginx', /created/);
adv(4);
expect('kubectl get pod waits', /Pending/);
run('mv /tmp/kube-scheduler.yaml /etc/kubernetes/manifests/');
adv(10);
expect('kubectl get pod waits', /Running/);
c.files.set('controlplane:/etc/kubernetes/manifests/static-web.yaml', 'apiVersion: v1\nkind: Pod\nmetadata:\n  name: static-web\nspec:\n  containers:\n  - name: web\n    image: nginx\n');
adv(4);
expect('kubectl get pod static-web-controlplane', /Running/);
// node failure
expect('ssh node01', /Welcome/);
expect('kubectl get nodes', /localhost:8080 was refused/);
expect('systemctl stop kubelet', /^$/);
expect('exit', /logout/);
adv(8);
expect('kubectl get nodes', /node01\s+NotReady/);
adv(16);
run('kubectl get pods -o wide');
run('ssh node01'); run('systemctl start kubelet'); run('exit'); adv(4);
expect('kubectl get nodes', /node01\s+Ready/);
// apiserver down
run('mv /etc/kubernetes/manifests/kube-apiserver.yaml /tmp/'); adv(3);
expect('kubectl get pods', /controlplane:6443 was refused/);
expect('crictl ps', /etcd/);
run('mv /tmp/kube-apiserver.yaml /etc/kubernetes/manifests/'); adv(5);
expect('kubectl get pods', /NAME/);
// misc
expect('kubectl top node', /CPU\(cores\)/);
run('kubectl rollout history deployment/shop'); run('kubectl get all');
expect('kubectl get all', /pod\/[\s\S]*service\/[\s\S]*deployment\.apps\//);
expect('kubectl get pods -A --field-selector status.phase=Running | head -3', /NAMESPACE/);
expect('kubectl label pod web tier=front', /labeled/);
expect('kubectl get pods -l tier=front --show-labels', /run=web,tier=front|tier=front/);
expect('kubectl get ds -A', /kube-proxy\s+3/);
expect('kubectl run tmp --rm -it --image=busybox -- wget -qO- shop', /Welcome to nginx[\s\S]*pod "tmp" deleted/);
expect('kubectl delete pod --all --force', /force deleted/); adv(8);
expect('kubectl create deployment d2 --image=nginx --dry-run=client -o yaml | grep -c image', /^1$/);
expect('kubectl get events | tail -3', /.+/);
expect('kubectl describe node node01 | grep -i taint', /Taints/);
expect('kubectl describe deployment shop', /RollingUpdateStrategy:\s+25% max unavailable, 25% max surge/);
expect('kubectl describe svc shop', /Endpoints:\s+10\.244/);
console.log(failed ? failed + ' FAILED' : 'all engine checks passed');
